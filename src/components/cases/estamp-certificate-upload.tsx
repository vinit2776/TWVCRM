"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import { ESTAMP_MAX_BYTES, estampUploadFolder } from "@/lib/estamp-certificate";

interface Props {
  caseId: string;
  agreementId: string;
  documentId: string | null;
  certificateNumber: string | null;
  locked: boolean;
  onSaved: () => void;
}

export function EstampCertificateUpload({ caseId, agreementId, documentId, certificateNumber, locked, onSaved }: Props) {
  const [number, setNumber] = useState(certificateNumber ?? "");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const open = async () => {
    const res = await fetch(`/api/documents/${documentId}/view`);
    const json = await res.json().catch(() => null);
    if (res.ok && json?.signedUrl) window.open(json.signedUrl, "_blank", "noopener");
    else toast.error("Could not open the certificate");
  };

  const save = async () => {
    const file = fileRef.current?.files?.[0];
    if (!documentId && !file) return toast.error("Choose the certificate file");
    setSaving(true);
    try {
      let filePath: string | undefined;
      if (file) {
        if (file.size > ESTAMP_MAX_BYTES) throw new Error("File must be under 10 MB");
        const urlRes = await fetch("/api/documents/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName: "estamp-certificate", mimeType: file.type, path: estampUploadFolder(caseId) }),
        });
        if (!urlRes.ok) throw new Error("Failed to get an upload link");
        const target = await urlRes.json();
        const { error } = await createBrowserClient().storage
          .from("crm-documents")
          .uploadToSignedUrl(target.path, target.token, file, { contentType: file.type });
        if (error) throw new Error(error.message);
        filePath = target.path;
      }
      const res = await fetch(`/api/cases/${caseId}/leave-license/estamp-certificate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agreement_id: agreementId, certificate_number: number, filePath, fileName: file?.name }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not save");
      toast.success("Certificate saved. It now sits in front of the agreement.");
      if (fileRef.current) fileRef.current.value = "";
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 border-t pt-3">
      <p className="mb-2 font-medium">E-stamp certificate</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="estamp-number">Certificate number</Label>
          <Input id="estamp-number" value={number} onChange={(e) => setNumber(e.target.value)} disabled={locked} maxLength={80} />
        </div>
        {!locked && (
          <div className="space-y-1">
            <Label htmlFor="estamp-file">{documentId ? "Replace the file (optional)" : "Certificate (PDF, PNG or JPG)"}</Label>
            <Input id="estamp-file" ref={fileRef} type="file" accept="application/pdf,image/png,image/jpeg" />
          </div>
        )}
      </div>
      <div className="mt-2 flex items-center gap-3">
        {!locked && (
          <Button size="sm" variant="outline" onClick={save} disabled={saving || !number.trim()}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save certificate
          </Button>
        )}
        {documentId
          ? <button type="button" className="text-sm underline" onClick={open}>View certificate</button>
          : <span className="text-xs text-muted-foreground">No certificate yet. It is needed before signing.</span>}
      </div>
    </div>
  );
}
