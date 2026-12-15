"use client";

import { useState, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Upload,
  FileText,
  CheckCircle,
  XCircle,
  Clock,
  Loader2,
  Eye,
  History,
  Ban,
  RotateCcw,
} from "lucide-react";
import { StatusBadge } from "@/components/shared/status-badge";
import { useCaseDocuments } from "@/hooks/use-cases";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import { prepareUpload, UploadTooLargeError } from "@/lib/uploads/upload-gate";
import { toast } from "sonner";
import { DocumentVersionsDialog } from "@/components/cases/document-versions-dialog";
import { useCurrentUser } from "@/providers/current-user-provider";
import { CASE_DOCUMENT_REVIEW_ROLES } from "@/lib/constants";
import type { CaseCheckWithRequirement } from "@/lib/compliance-evidence-rules";

interface CaseDocumentsTabProps {
  caseId: string;
  /** The case's checks, to show what each document settles. */
  checks?: CaseCheckWithRequirement[];
  reloadKey?: number;
  onChanged?: () => void;
}

// What needs someone comes first.
const DOCUMENT_ORDER: Record<string, number> = { uploaded: 0, rejected: 1, pending: 2, deferred: 2, waived: 3, approved: 4 };

export function CaseDocumentsTab({ caseId, checks = [], reloadKey = 0, onChanged }: CaseDocumentsTabProps) {
  const { data: documents, loading, refetch: reread } = useCaseDocuments(caseId);
  const refetch = () => { reread(); onChanged?.(); };
  useEffect(() => { if (reloadKey) reread(); }, [reloadKey, reread]);
  const { user } = useCurrentUser();
  const canReview = !!user?.role && (CASE_DOCUMENT_REVIEW_ROLES as readonly string[]).includes(user.role);
  const supports = (label: string) => checks.filter((c) => c.requirement?.mode !== "derived" && c.requirement?.needs.includes(label));
  const willPass = (label: string) => checks.filter((c) => c.status === "pending" && c.requirement?.mode === "auto" && c.requirement.missing.length === 1 && c.requirement.missing[0] === label);
  const [uploading, setUploading] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewDocId, setReviewDocId] = useState<string | null>(null);
  const [reviewAction, setReviewAction] = useState<"approved" | "rejected">("approved");
  const [rejectionReason, setRejectionReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [history, setHistory] = useState<{ id: string; label: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);

  // Waiver state — a permanent decision not to collect a requirement.
  const [waiveDocId, setWaiveDocId] = useState<string | null>(null);
  const [waiveLabel, setWaiveLabel] = useState("");
  const [waiveReason, setWaiveReason] = useState("");
  const [waiving, setWaiving] = useState(false);
  const [unwaiving, setUnwaiving] = useState<string | null>(null);
  // Hidden until migration 00535 is applied — see /api/kyc/waiver-available.
  const [waiverAvailable, setWaiverAvailable] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/kyc/waiver-available")
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (live && j?.data?.available) setWaiverAvailable(true); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const handleWaive = async () => {
    if (!waiveDocId || !waiveReason.trim()) return;
    setWaiving(true);
    const res = await fetch(`/api/cases/${caseId}/documents/${waiveDocId}/waive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: waiveReason.trim() }),
    });
    setWaiving(false);
    if (res.ok) {
      toast.success("Requirement waived — it will no longer be chased");
      setWaiveDocId(null);
      setWaiveReason("");
      refetch();
    } else {
      const err = await res.json().catch(() => null);
      toast.error(err?.error || "Failed to waive document");
    }
  };

  const handleUnwaive = async (docId: string) => {
    setUnwaiving(docId);
    const res = await fetch(`/api/cases/${caseId}/documents/${docId}/waive`, { method: "DELETE" });
    setUnwaiving(null);
    if (res.ok) {
      toast.success("Waiver removed — document is now pending");
      refetch();
    } else {
      const err = await res.json().catch(() => null);
      toast.error(err?.error || "Failed to remove the waiver");
    }
  };

  const handleView = async (docId: string) => {
    setViewing(docId);
    try {
      const res = await fetch(`/api/cases/${caseId}/documents/${docId}/view`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Failed to get document URL");
      }
      const { url } = await res.json();
      window.open(url, "_blank");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to view document");
    } finally {
      setViewing(null);
    }
  };

  const handleUpload = async (docId: string, raw: File) => {
    setUploading(docId);
    try {
      // Normalize before sending: images → JPEG 2048px, PDFs → stripped.
      const file = await prepareUpload(raw);
      if (!file) return;

      // Upload straight to storage via a signed URL — routing the file through
      // our API hits Vercel's 4.5MB body limit ("Request Entity Too Large").
      const urlRes = await fetch("/api/documents/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type,
          path: `case-documents/${caseId}`,
        }),
      });
      if (!urlRes.ok) throw new Error("Failed to get upload URL");
      const { token, path: filePath } = await urlRes.json();

      const supabase = createBrowserClient();
      const { error: storageError } = await supabase.storage
        .from("crm-documents")
        .uploadToSignedUrl(filePath, token, file, {
          contentType: file.type || "application/octet-stream",
        });
      if (storageError) throw new Error(storageError.message);

      const res = await fetch(`/api/cases/${caseId}/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          document_id: docId,
          filePath,
          fileName: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Upload failed");
      }

      toast.success(
        documents.find((d) => d.id === docId)?.document_id
          ? "Replaced. The earlier file is under History; approve the new one."
          : "Document uploaded successfully"
      );
      refetch();
    } catch (err) {
      if (err instanceof UploadTooLargeError) {
        toast.error(err.message);
      } else {
        toast.error(err instanceof Error ? err.message : "Upload failed");
      }
    } finally {
      setUploading(null);
    }
  };

  const handleReview = async () => {
    if (!reviewDocId) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/documents/${reviewDocId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: reviewAction,
          rejection_reason: reviewAction === "rejected" ? rejectionReason : undefined,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Review failed");
      }

      toast.success(`Document ${reviewAction}`);
      setReviewOpen(false);
      setRejectionReason("");
      refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Review failed");
    } finally {
      setSubmitting(false);
    }
  };

  const required = documents.filter((d) => d.is_required);
  const optional = documents.filter((d) => !d.is_required);
  const approvedCount = documents.filter((d) => d.status === "approved").length;
  const totalRequired = required.length;

  return (
    <div className="space-y-4">
      {/* Summary */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4 text-sm">
          <span className="text-muted-foreground">
            {approvedCount}/{totalRequired} required documents approved
          </span>
          <div className="w-32 h-2 bg-gray-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-teal-500 rounded-full transition-all"
              style={{ width: `${totalRequired > 0 ? (approvedCount / totalRequired) * 100 : 0}%` }}
            />
          </div>
        </div>
      </div>

      {loading && !documents.length ? (
        <div className="text-center py-8 text-muted-foreground">Loading documents...</div>
      ) : documents.length === 0 ? (
        <div className="text-center py-8 text-muted-foreground text-sm">
          No documents required for this case.
        </div>
      ) : (
        <div className="space-y-3">
          {[...documents].sort((a, b) => (DOCUMENT_ORDER[a.status] ?? 2) - (DOCUMENT_ORDER[b.status] ?? 2)).map((doc) => (
            <Card key={doc.id}>
              <CardContent className="pt-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <FileText className="h-5 w-5 text-muted-foreground" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-sm">{doc.label}</span>
                        {doc.is_required && (
                          <Badge variant="outline" className="text-xs">Required</Badge>
                        )}
                        <StatusBadge type="case_doc_status" value={doc.status} />
                      </div>
                      {supports(doc.label).length > 0 && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">Supports:</span>
                          {supports(doc.label).map((c) => (
                            <span key={c.id} className={`rounded-full border px-2 py-0.5 text-[11px] ${c.status === "passed" ? "border-green-200 bg-green-50 text-green-800" : "text-muted-foreground"}`}>
                              {c.status === "passed" ? "✓ " : ""}{c.check_name}
                            </span>
                          ))}
                        </div>
                      )}
                      {doc.rejection_reason && (
                        <p className="text-xs text-red-500 mt-1">Reason: {doc.rejection_reason}</p>
                      )}
                      {doc.status === "waived" && (
                        <p className="text-xs text-slate-600 mt-1 italic">
                          Will not be collected{doc.waived_reason ? ` — “${doc.waived_reason}”` : ""}
                        </p>
                      )}
                      {(doc.status === "approved" || doc.status === "rejected") && doc.reviewed_at && (
                        <p className={`text-xs mt-1 ${doc.status === "approved" ? "text-green-600" : "text-red-500"}`}>
                          {doc.status === "approved" ? "Approved" : "Rejected"}
                          {doc.reviewer?.full_name && <> by <span className="font-medium">{doc.reviewer.full_name}</span></>}
                          {" on "}
                          {new Date(doc.reviewed_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}
                          {" at "}
                          {new Date(doc.reviewed_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {/* Always shown, so it is plain why there is nothing to open yet */}
                    {!doc.document_id && (
                      <Button size="sm" variant="ghost" disabled>
                        <Eye className="mr-2 h-4 w-4" />
                        No file to view
                      </Button>
                    )}
                    {doc.document_id && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={viewing === doc.id}
                        onClick={() => handleView(doc.id)}
                      >
                        {viewing === doc.id ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                          <Eye className="mr-2 h-4 w-4" />
                        )}
                        View
                      </Button>
                    )}
                    {(doc.document?.version ?? 1) > 1 && (
                      <Button size="sm" variant="ghost" onClick={() => setHistory({ id: doc.id, label: doc.label })}>
                        <History className="mr-1 h-4 w-4" />
                        History ({doc.document!.version})
                      </Button>
                    )}
                    {(doc.status === "pending" || doc.status === "rejected" || doc.status === "uploaded" || (doc.status === "approved" && canReview)) && (
                      <>
                        <input
                          type="file"
                          ref={activeDocId === doc.id ? fileInputRef : undefined}
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleUpload(doc.id, file);
                          }}
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={uploading === doc.id}
                          onClick={() => {
                            setActiveDocId(doc.id);
                            setTimeout(() => fileInputRef.current?.click(), 0);
                          }}
                        >
                          {uploading === doc.id ? (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          ) : (
                            <Upload className="mr-2 h-4 w-4" />
                          )}
                          {doc.document_id ? "Replace" : "Upload"}
                        </Button>
                      </>
                    )}
                    {waiverAvailable && doc.is_required && doc.status !== "approved" && doc.status !== "waived" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-slate-600"
                        onClick={() => {
                          setWaiveDocId(doc.id);
                          setWaiveLabel(doc.label);
                          setWaiveReason("");
                        }}
                      >
                        <Ban className="mr-1 h-4 w-4" />
                        Waive
                      </Button>
                    )}
                    {doc.status === "waived" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground"
                        disabled={unwaiving === doc.id}
                        onClick={() => handleUnwaive(doc.id)}
                      >
                        {unwaiving === doc.id
                          ? <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                          : <RotateCcw className="mr-1 h-4 w-4" />}
                        Remove waiver
                      </Button>
                    )}
                    {/* A wrong approval has to be undoable; rejecting reopens its checks. */}
                    {doc.status === "approved" && canReview && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-red-600"
                        onClick={() => {
                          setReviewDocId(doc.id);
                          setReviewAction("rejected");
                          setReviewOpen(true);
                        }}
                      >
                        <XCircle className="mr-1 h-4 w-4" />
                        Reject
                      </Button>
                    )}
                    {doc.status === "uploaded" && !canReview && (
                      <span className="text-xs text-amber-700">Approval: admin, manager, sales, coordinator or office admin</span>
                    )}
                    {doc.status === "uploaded" && canReview && (
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-green-600"
                          onClick={() => {
                            setReviewDocId(doc.id);
                            setReviewAction("approved");
                            setReviewOpen(true);
                          }}
                        >
                          <CheckCircle className="mr-1 h-4 w-4" />
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-red-600"
                          onClick={() => {
                            setReviewDocId(doc.id);
                            setReviewAction("rejected");
                            setReviewOpen(true);
                          }}
                        >
                          <XCircle className="mr-1 h-4 w-4" />
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Waive Dialog */}
      <Dialog open={!!waiveDocId} onOpenChange={(v) => { if (!v) setWaiveDocId(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Ban className="h-4 w-4 text-slate-600" />
              Waive Requirement
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-md bg-muted/50 border px-3 py-2 text-sm font-medium">
              {waiveLabel}
            </div>
            <Textarea
              rows={3}
              value={waiveReason}
              onChange={(e) => setWaiveReason(e.target.value)}
              placeholder="e.g. Proprietorship — no MOA/AOA exists for this entity type"
            />
            <p className="text-xs text-muted-foreground">
              A waiver has no expiry date. This document will never be collected and drops out of
              the weekly KYC reminders permanently.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWaiveDocId(null)}>Cancel</Button>
            <Button
              onClick={handleWaive}
              disabled={waiving || !waiveReason.trim()}
              className="bg-slate-700 hover:bg-slate-800 text-white"
            >
              {waiving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Waive Requirement
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DocumentVersionsDialog caseId={caseId} slot={history} onClose={() => setHistory(null)} />

      {/* Review Dialog */}
      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {reviewAction === "approved" ? "Approve Document" : "Reject Document"}
            </DialogTitle>
          </DialogHeader>
          {reviewAction === "rejected" && (
            <div className="space-y-2">
              <label className="text-sm font-medium">Rejection Reason</label>
              <Textarea
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="Please specify why this document is being rejected..."
                rows={3}
              />
            </div>
          )}
          {reviewAction === "approved" && (
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>Are you sure you want to approve this document?</p>
              {(() => {
                const label = documents.find((d) => d.id === reviewDocId)?.label;
                const passing = label ? willPass(label) : [];
                return passing.length ? <p className="text-foreground">This will also pass: {passing.map((c) => c.check_name).join(", ")}.</p> : null;
              })()}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReviewOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleReview}
              disabled={submitting}
              variant={reviewAction === "rejected" ? "destructive" : "default"}
            >
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {reviewAction === "approved" ? "Approve" : "Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
