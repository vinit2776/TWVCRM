"use client";

import type React from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { toast } from "sonner";
import { createClient as createBrowserClient } from "@/lib/supabase/client";

const ACCEPTED_FILE_TYPES = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

function validateFile(file: File): string | null {
  if (!ACCEPTED_FILE_TYPES.includes(file.type)) {
    return "Only PDF, JPEG, PNG, or WebP files are accepted";
  }
  if (file.size > MAX_FILE_SIZE) {
    return "File size must be under 10 MB";
  }
  return null;
}

// ─── File upload helper ───────────────────────────────────────────────────────
export async function uploadFile(file: File, bucket: string): Promise<string> {
  const supabase = createBrowserClient();
  const ext = file.name.split(".").pop() ?? "pdf";
  const filePath = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const { error } = await supabase.storage.from(bucket).upload(filePath, file);
  if (error) throw new Error(error.message);
  const { data } = supabase.storage.from(bucket).getPublicUrl(filePath);
  return data.publicUrl;
}

// ─── File attachment display ──────────────────────────────────────────────────
export function FileAttachment({
  file,
  onRemove,
}: {
  file: File;
  onRemove: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2.5">
      <FileText className="h-4 w-4 text-primary flex-shrink-0" />
      <span className="text-sm flex-1 truncate">{file.name}</span>
      <span className="text-xs text-muted-foreground">
        {(file.size / 1024).toFixed(0)} KB
      </span>
      <button
        type="button"
        onClick={onRemove}
        className="ml-1 text-muted-foreground hover:text-destructive"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export function FileDropzone({
  fileRef,
  label,
  required,
  onChange,
}: {
  fileRef: React.RefObject<HTMLInputElement | null>;
  label: string;
  required?: boolean;
  onChange: (file: File) => void;
}) {
  return (
    <div
      className="flex items-center justify-center rounded-md border-2 border-dashed border-muted-foreground/25 px-4 py-5 cursor-pointer hover:border-muted-foreground/50 transition-colors"
      onClick={() => fileRef.current?.click()}
    >
      <div className="text-center">
        <Paperclip className="h-5 w-5 text-muted-foreground mx-auto mb-1" />
        <p className="text-sm text-muted-foreground">
          {label}
        </p>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,.webp"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const err = validateFile(f);
          if (err) { toast.error(err); e.target.value = ""; return; }
          onChange(f);
        }}
      />
    </div>
  );
}
