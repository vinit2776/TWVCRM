"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CheckCircle2,
  Eye,
  XCircle,
  AlertTriangle,
  Clock,
  Loader2,
  Shield,
} from "lucide-react";
import { StatusBadge } from "@/components/shared/status-badge";
import { useCaseCompliance } from "@/hooks/use-cases";
import { ComplianceEvidence } from "@/components/cases/compliance-evidence";
import { useCurrentUser } from "@/providers/current-user-provider";
import { complianceUpdateError, type CaseCheckWithRequirement, type CheckRequirement } from "@/lib/compliance-evidence-rules";
import { COMPLIANCE_WAIVE_ROLES } from "@/lib/constants";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface CaseComplianceTabProps {
  caseId: string;
  reloadKey?: number;
  onChanged?: () => void;
}

const STATUS_ICONS: Record<string, React.ReactNode> = {
  pending: <Clock className="h-4 w-4 text-gray-400" />,
  passed: <CheckCircle2 className="h-4 w-4 text-green-500" />,
  failed: <XCircle className="h-4 w-4 text-red-500" />,
  waived: <AlertTriangle className="h-4 w-4 text-yellow-500" />,
};

export function CaseComplianceTab({ caseId, reloadKey = 0, onChanged }: CaseComplianceTabProps) {
  const { data: checks, loading, refetch: reread } = useCaseCompliance(caseId);
  const refetch = () => { reread(); onChanged?.(); };
  useEffect(() => { if (reloadKey) reread(); }, [reloadKey, reread]);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [selectedCheck, setSelectedCheck] = useState<string | null>(null);
  // Any check, decided or not, can be opened to see what it was judged against.
  const [viewingCheck, setViewingCheck] = useState<string | null>(null);
  const [newStatus, setNewStatus] = useState<string>("passed");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { user } = useCurrentUser();
  const canWaive = !!user?.role && (COMPLIANCE_WAIVE_ROLES as readonly string[]).includes(user.role);
  const reviewing = checks.find((c) => c.id === selectedCheck) as ((typeof checks)[number] & { requirement?: CheckRequirement }) | undefined;
  // The server works out what is missing; this only words it the way the server would.
  const blocked = reviewing
    ? complianceUpdateError({
        status: newStatus,
        checkName: reviewing.check_name,
        documents: (reviewing.requirement?.missing ?? []).map((label) => ({ document_type: "", label, is_required: true, status: "pending" })),
        note: notes,
        role: user?.role,
      })
    : null;
  const missing = newStatus === "passed" ? reviewing?.requirement?.missing ?? [] : [];
  const reason = missing.length ? `Upload and approve before passing: ${missing.join(", ")}.`
    : newStatus === "passed" && !reviewing?.requirement?.needsNote ? null
    : blocked;

  const handleUpdate = async () => {
    if (!selectedCheck) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/compliance`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          check_id: selectedCheck,
          status: newStatus,
          notes: notes || undefined,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Update failed");
      }

      toast.success("Compliance check updated");
      setUpdateOpen(false);
      setNotes("");
      refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Update failed");
    } finally {
      setSubmitting(false);
    }
  };

  // "All required documents approved" restates the document list, so it is not shown.
  const modeOf = (check: (typeof checks)[number]) => (check as unknown as CaseCheckWithRequirement).requirement;
  const shown = checks.filter((c) => modeOf(c)?.mode !== "derived");
  const done = shown.filter((c) => c.status === "passed" || c.status === "waived").length;
  const groups = [
    { title: "Need a person", rows: shown.filter((c) => modeOf(c)?.mode !== "auto") },
    { title: "Passed from documents", rows: shown.filter((c) => modeOf(c)?.mode === "auto") },
  ].filter((g) => g.rows.length);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Shield className="h-4 w-4 text-muted-foreground" />
        <span className="font-medium">{done} of {shown.length} checks done</span>
        <div className="h-2 w-40 overflow-hidden rounded-full bg-gray-200">
          <div className="h-full rounded-full bg-green-500 transition-all" style={{ width: `${shown.length ? (done / shown.length) * 100 : 0}%` }} />
        </div>
      </div>

      {loading && !checks.length ? (
        <div className="text-center py-8 text-muted-foreground">Loading compliance checks...</div>
      ) : shown.length === 0 ? (
        <div className="text-center py-8 text-muted-foreground text-sm">No compliance checks for this case.</div>
      ) : (
        groups.map((group) => (
          <div key={group.title} className="space-y-2">
            <h4 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">{group.title}</h4>
            {group.rows.map((check) => {
              const requirement = modeOf(check);
              const waiting = check.status === "pending" && !!requirement?.missing.length;
              return (
                <Card key={check.id}>
                  <CardContent className="pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-3">
                        {STATUS_ICONS[check.status]}
                        <div>
                          <span className="font-medium text-sm">{check.check_name}</span>
                          {waiting && <p className="text-xs text-muted-foreground mt-0.5">Needs: {requirement!.missing.join(", ")}</p>}
                          {check.notes && <p className="text-xs text-muted-foreground mt-0.5">{check.notes}</p>}
                          {check.checker && <p className="text-xs text-muted-foreground">By {(check.checker as { full_name: string }).full_name}</p>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge type="compliance_status" value={check.status} />
                        <Button size="sm" variant="ghost" onClick={() => setViewingCheck(check.id)}>
                          <Eye className="mr-1.5 h-4 w-4" />
                          Documents
                        </Button>
                        {check.status !== "passed" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setSelectedCheck(check.id);
                              setNewStatus("passed");
                              setNotes("");
                              setUpdateOpen(true);
                            }}
                          >
                            {requirement?.mode === "confirm" && !waiting ? "Confirm" : "Review"}
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        ))
      )}

      <Dialog open={!!viewingCheck} onOpenChange={(open) => { if (!open) setViewingCheck(null); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{checks.find((c) => c.id === viewingCheck)?.check_name ?? "Documents"}</DialogTitle>
          </DialogHeader>
          {viewingCheck && (
            <ComplianceEvidence
              caseId={caseId}
              needs={(checks.find((c) => c.id === viewingCheck) as { requirement?: CheckRequirement } | undefined)?.requirement?.needs}
              onChanged={refetch}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Update Dialog */}
      <Dialog open={updateOpen} onOpenChange={setUpdateOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {checks.find((c) => c.id === selectedCheck)?.check_name ?? "Update Compliance Check"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {updateOpen && <ComplianceEvidence caseId={caseId} needs={reviewing?.requirement?.needs} onChanged={refetch} />}
            <div className="space-y-2">
              <label className="text-sm font-medium">Result</label>
              <Select value={newStatus} onValueChange={setNewStatus}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="passed">Passed</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                  {canWaive && <SelectItem value="waived">Waived</SelectItem>}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">
                Notes{newStatus === "waived" || (newStatus === "passed" && reviewing?.requirement?.needsNote) ? " (required)" : ""}
              </label>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional notes..."
                rows={3}
              />
            </div>
            {reason && (
              <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {reason}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUpdateOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleUpdate} disabled={submitting || !!reason}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Update
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
