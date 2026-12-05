"use client";

/**
 * The case's documents beside a compliance check: upload what is missing, view
 * it, and approve or reject it, without leaving the review.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle, Eye, Loader2, Upload, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/shared/status-badge";
import { useCurrentUser } from "@/providers/current-user-provider";
import { prepareUpload, UploadTooLargeError } from "@/lib/uploads/upload-gate";
import { CASE_DOCUMENT_REVIEW_ROLES } from "@/lib/constants";
import { DocumentVersionsDialog } from "@/components/cases/document-versions-dialog";

interface EvidenceDoc {
  id: string;
  label: string;
  status: string;
  rejection_reason?: string | null;
  document?: { file_name?: string | null; file_path?: string | null; version?: number | null } | null;
}

interface Preview {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
}

export function ComplianceEvidence({
  caseId, needs = [], onChanged,
}: {
  caseId: string;
  /** Labels this check is judged against; listed first. */
  needs?: string[];
  /** Called after an upload or a decision, so the check's requirement is re-read. */
  onChanged: () => void;
}) {
  const { user } = useCurrentUser();
  const canReview = !!user?.role && (CASE_DOCUMENT_REVIEW_ROLES as readonly string[]).includes(user.role);
  const [docs, setDocs] = useState<EvidenceDoc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [history, setHistory] = useState<{ id: string; label: string } | null>(null);
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/cases/${caseId}/documents`);
      if (!res.ok) throw new Error();
      setDocs((await res.json()).data ?? []);
    } catch {
      setError("Could not load the case documents.");
    }
  }, [caseId]);

  useEffect(() => { load(); }, [load]);

  const run = async (docId: string, action: () => Promise<void>, fallback: string) => {
    setBusy(docId);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof UploadTooLargeError) setError(err.message);
      else setError(err instanceof Error && err.message ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  };

  const open = (docId: string) => run(docId, async () => {
    const res = await fetch(`/api/cases/${caseId}/documents/${docId}/view`);
    const json = await res.json();
    if (!res.ok) throw new Error(json.error);
    setPreview({ id: docId, url: json.url, fileName: json.file_name ?? "document", mimeType: json.mime_type ?? "" });
  }, "Could not open the document.");

  const changed = async () => {
    await load();
    onChanged();
  };

  const upload = (docId: string, raw: File) => run(docId, async () => {
    const file = await prepareUpload(raw);
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    form.append("document_id", docId);
    const res = await fetch(`/api/cases/${caseId}/documents`, { method: "POST", body: form });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error);
    toast.success("Document uploaded. View it, then approve it.");
    await changed();
  }, "Upload failed.");

  const decide = (docId: string, status: "approved" | "rejected", reason?: string) => run(docId, async () => {
    const res = await fetch(`/api/cases/${caseId}/documents/${docId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, rejection_reason: reason }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error);
    toast.success(`Document ${status}`);
    setRejecting(null);
    await changed();
  }, "Could not record the decision.");

  const sorted = [...(docs ?? [])].sort((a, b) => Number(needs.includes(b.label)) - Number(needs.includes(a.label)));

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Documents on this case</p>
      <DocumentVersionsDialog caseId={caseId} slot={history} onClose={() => setHistory(null)} />
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      {!docs && !error && <p className="text-sm text-muted-foreground">Loading documents...</p>}
      <input
        ref={fileInput}
        type="file"
        className="hidden"
        aria-label="Document file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file && uploadTarget.current) upload(uploadTarget.current, file);
          e.target.value = "";
        }}
      />
      {sorted.length > 0 && (
        <ul className="max-h-56 divide-y overflow-y-auto rounded-md border">
          {sorted.map((d) => {
            const hasFile = !!d.document?.file_path;
            const working = busy === d.id;
            return (
              <li key={d.id} className="space-y-1.5 px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-medium">{d.label}</span>
                    {needs.includes(d.label) && <Badge variant="outline" className="text-xs">Needed for this check</Badge>}
                    <StatusBadge type="case_doc_status" value={d.status} />
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {working && <Loader2 className="h-4 w-4 animate-spin" />}
                    {hasFile && (
                      <Button type="button" size="sm" variant={preview?.id === d.id ? "default" : "outline"} onClick={() => open(d.id)} disabled={working}>
                        <Eye className="h-3.5 w-3.5" />
                        View
                      </Button>
                    )}
                    {(d.status === "pending" || d.status === "rejected" || d.status === "uploaded" || (d.status === "approved" && canReview)) && (
                      <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => { uploadTarget.current = d.id; fileInput.current?.click(); }}>
                        <Upload className="h-3.5 w-3.5" />
                        {hasFile ? "Replace" : "Upload"}
                      </Button>
                    )}
                    {d.status === "approved" && canReview && (
                      <Button type="button" size="sm" variant="ghost" className="text-red-600" disabled={working} onClick={() => setRejecting({ id: d.id, reason: "" })}>
                        <XCircle className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                    )}
                    {(d.document?.version ?? 1) > 1 && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setHistory({ id: d.id, label: d.label })}>
                        History ({d.document!.version})
                      </Button>
                    )}
                    {d.status === "uploaded" && canReview && (
                      <>
                        <Button type="button" size="sm" variant="outline" className="text-green-600" disabled={working} onClick={() => decide(d.id, "approved")}>
                          <CheckCircle className="h-3.5 w-3.5" />
                          Approve
                        </Button>
                        <Button type="button" size="sm" variant="outline" className="text-red-600" disabled={working} onClick={() => setRejecting({ id: d.id, reason: "" })}>
                          <XCircle className="h-3.5 w-3.5" />
                          Reject
                        </Button>
                      </>
                    )}
                  </span>
                </div>
                {d.status === "uploaded" && !canReview && (
                  <p className="text-xs text-muted-foreground">Awaiting approval by admin, manager, sales, coordinator or office admin.</p>
                )}
                {d.rejection_reason && <p className="text-xs text-red-500">Rejected: {d.rejection_reason}</p>}
                {rejecting?.id === d.id && (
                  <div className="flex flex-wrap gap-2">
                    <Input value={rejecting.reason} onChange={(e) => setRejecting({ id: d.id, reason: e.target.value })} placeholder="Why is it rejected?" aria-label="Rejection reason" className="h-9 min-w-0 flex-1" />
                    <Button type="button" size="sm" variant="destructive" disabled={!rejecting.reason.trim() || working} onClick={() => decide(d.id, "rejected", rejecting.reason.trim())}>Confirm reject</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setRejecting(null)}>Cancel</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {preview && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="truncate">{preview.fileName}</span>
            <a href={preview.url} target="_blank" rel="noreferrer" className="shrink-0 underline">Open in new tab</a>
          </div>
          {preview.mimeType.startsWith("image/") ? (
            // Signed storage URL, expires in an hour: next/image would only cache it.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview.url} alt={preview.fileName} className="max-h-80 w-full rounded-md border object-contain" />
          ) : (
            <iframe src={preview.url} title={preview.fileName} className="h-80 w-full rounded-md border" />
          )}
        </div>
      )}
    </div>
  );
}
