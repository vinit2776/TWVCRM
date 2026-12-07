"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2, Paperclip, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import { referenceUploadFolder } from "@/lib/case-invoice-references";

interface Doc { id: string; file_name: string; file_size: number | null; url: string | null }

export function InvoiceReferenceDocs({ caseId }: { caseId: string }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [locked, setLocked] = useState(false);
  const [allowed, setAllowed] = useState(true);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/cases/${caseId}/invoice/references`);
    if (res.status === 403) return setAllowed(false);
    const json = await res.json().catch(() => null);
    if (res.ok) {
      setDocs(json.data);
      setLocked(json.locked);
    }
  }, [caseId]);

  useEffect(() => { void load(); }, [load]);

  const add = async (file: File) => {
    setBusy(true);
    try {
      const urlRes = await fetch("/api/documents/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: "reference", mimeType: file.type, path: referenceUploadFolder(caseId) }),
      });
      if (!urlRes.ok) throw new Error("Failed to get an upload link");
      const target = await urlRes.json();
      const { error } = await createBrowserClient().storage
        .from("crm-documents")
        .uploadToSignedUrl(target.path, target.token, file, { contentType: file.type });
      if (error) throw new Error(error.message);
      const res = await fetch(`/api/cases/${caseId}/invoice/references`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: target.path, fileName: file.name }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not attach the file");
      toast.success(`${file.name} will go with the invoice`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not attach the file");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const remove = async (doc: Doc) => {
    setBusy(true);
    const res = await fetch(`/api/cases/${caseId}/invoice/references?document=${doc.id}`, { method: "DELETE" });
    const json = await res.json().catch(() => null);
    if (!res.ok) toast.error(json?.error || "Could not remove the file");
    await load();
    setBusy(false);
  };

  if (!allowed) return null;

  return (
    <Card>
      <CardContent className="py-4 space-y-2 text-sm">
        <p className="font-medium">Reference documents for the invoice</p>
        <p className="text-xs text-muted-foreground">
          {locked
            ? "The invoice has been sent, so these are fixed."
            : "Added as extra pages after the invoice. PDF, PNG or JPG, up to 10 files and 10 MB."}
        </p>
        {docs.length > 0 && (
          <ul className="space-y-1">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center gap-2">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                {d.url
                  ? <a className="underline truncate" href={d.url} target="_blank" rel="noopener noreferrer">{d.file_name}</a>
                  : <span className="truncate">{d.file_name}</span>}
                <span className="text-xs text-muted-foreground">{d.file_size ? `${Math.ceil(d.file_size / 1024)} KB` : ""}</span>
                {!locked && (
                  <Button size="sm" variant="ghost" aria-label={`Remove ${d.file_name}`} disabled={busy} onClick={() => remove(d)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!locked && (
          <>
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              accept="application/pdf,image/png,image/jpeg"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void add(f); }}
            />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Paperclip className="mr-2 h-4 w-4" />}
              Attach document
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
