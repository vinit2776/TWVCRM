"use client";

/** The files a case requirement has held, with the replaced ones still viewable. */

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDate } from "@/lib/utils";

interface Version {
  id: string;
  version: number;
  current: boolean;
  file_name: string;
  uploaded_at: string;
  uploaded_by: string | null;
  note: string | null;
  url: string | null;
}

export function DocumentVersionsDialog({
  caseId, slot, onClose,
}: {
  caseId: string;
  slot: { id: string; label: string } | null;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [failed, setFailed] = useState(false);
  const slotId = slot?.id;

  useEffect(() => {
    if (!slotId) return;
    let live = true;
    setVersions(null);
    setFailed(false);
    fetch(`/api/cases/${caseId}/documents/${slotId}/versions`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const json = await res.json();
        if (live) setVersions(json.data);
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [caseId, slotId]);

  return (
    <Dialog open={!!slot} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{slot?.label}: file history</DialogTitle>
        </DialogHeader>
        {failed && <p className="text-sm text-red-500">Could not load the file history.</p>}
        {!versions && !failed && <p className="text-sm text-muted-foreground">Loading...</p>}
        <ul className="divide-y">
          {versions?.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  Version {v.version}
                  {v.current && <Badge variant="outline" className="text-xs">Current</Badge>}
                </p>
                <p className="truncate text-xs text-muted-foreground">{v.file_name}</p>
                <p className="text-xs text-muted-foreground">
                  Uploaded {formatDate(v.uploaded_at)}{v.uploaded_by ? ` by ${v.uploaded_by}` : ""}
                </p>
                {v.note && <p className="text-xs text-muted-foreground">{v.note}</p>}
              </div>
              {v.url ? <a href={v.url} target="_blank" rel="noreferrer" className="underline">View</a> : <span className="text-xs text-muted-foreground">File unavailable</span>}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
