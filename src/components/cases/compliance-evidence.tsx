"use client";

/** The case's documents, viewable beside a compliance check so it can be judged against them. */

import { useEffect, useState } from "react";
import { Eye, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/shared/status-badge";

interface EvidenceDoc {
  id: string;
  label: string;
  status: string;
  document?: { file_name?: string | null; file_path?: string | null } | null;
}

interface Preview {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
}

export function ComplianceEvidence({ caseId }: { caseId: string }) {
  const [docs, setDocs] = useState<EvidenceDoc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/cases/${caseId}/documents`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const json = await res.json();
        if (live) setDocs(json.data ?? []);
      })
      .catch(() => { if (live) setError("Could not load the case documents."); });
    return () => { live = false; };
  }, [caseId]);

  const open = async (docId: string) => {
    setOpening(docId);
    setError(null);
    try {
      const res = await fetch(`/api/cases/${caseId}/documents/${docId}/view`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setPreview({ id: docId, url: json.url, fileName: json.file_name ?? "document", mimeType: json.mime_type ?? "" });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not open the document.");
    } finally {
      setOpening(null);
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Documents on this case</p>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {!docs && !error && <p className="text-sm text-muted-foreground">Loading documents...</p>}
      {docs && !docs.some((d) => d.document?.file_path) && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Nothing has been uploaded yet, so there is no document to check this against.
        </p>
      )}
      {docs && docs.length > 0 && (
        <ul className="max-h-40 divide-y overflow-y-auto rounded-md border">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 truncate">{d.label}</span>
              <span className="flex shrink-0 items-center gap-2">
                <StatusBadge type="case_doc_status" value={d.status} />
                {d.document?.file_path ? (
                  <Button type="button" size="sm" variant={preview?.id === d.id ? "default" : "outline"} onClick={() => open(d.id)} disabled={opening === d.id}>
                    {opening === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                    View
                  </Button>
                ) : (
                  <span className="text-xs text-muted-foreground">No file</span>
                )}
              </span>
            </li>
          ))}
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
